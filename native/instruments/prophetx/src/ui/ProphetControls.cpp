#include "ProphetControls.h"
#include "nt/BackgroundCache.h"

#include <cmath>

namespace prophetx::ui
{

// ============================================================================
// LabeledKnob
// ============================================================================
LabeledKnob::LabeledKnob(const juce::String& labelText, bool bipolar, bool compact)
    : label(labelText), isCompact(compact)
{
    slider.setSliderStyle(juce::Slider::RotaryHorizontalVerticalDrag);
    slider.setTextBoxStyle(juce::Slider::NoTextBox, false, 0, 0);
    slider.setRotaryParameters(juce::MathConstants<float>::pi * 1.22f,
                               juce::MathConstants<float>::pi * 2.78f,
                               true);
    slider.setDoubleClickReturnValue(true, bipolar ? 0.0 : 0.5);
    slider.getProperties().set("bipolar", bipolar);
    addAndMakeVisible(slider);
}

void LabeledKnob::attachTo(juce::AudioProcessorValueTreeState& apvts, const juce::String& paramId)
{
    state = &apvts;
    parameterId = paramId;
    attachment = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(apvts, paramId, slider);
    if (auto* p = apvts.getParameter(paramId))
        slider.setDoubleClickReturnValue(true, p->convertFrom0to1(p->getDefaultValue()));
}

void LabeledKnob::syncFromParam()
{
    if (state != nullptr)
    {
        if (auto* raw = state->getRawParameterValue(parameterId))
        {
            const double next = static_cast<double>(raw->load(std::memory_order_relaxed));
            if (std::abs(slider.getValue() - next) > 1.0e-5)
                slider.setValue(next, juce::dontSendNotification);
        }
    }
}

void LabeledKnob::resized()
{
    const int labelH = isCompact ? 13 : 15;
    auto area = getLocalBounds();
    auto knobArea = area.withTrimmedBottom(labelH);
    const int side = std::min(knobArea.getWidth(), knobArea.getHeight());
    slider.setBounds(knobArea.withSizeKeepingCentre(side, side));
}

void LabeledKnob::paint(juce::Graphics& g)
{
    const int labelH = isCompact ? 13 : 15;
    auto labelArea = getLocalBounds().removeFromBottom(labelH);
    g.setColour(Colors::silkscreenWhite.withAlpha(0.92f));
    g.setFont(juce::FontOptions(isCompact ? 9.0f : 9.8f, juce::Font::bold));
    g.drawFittedText(label, labelArea, juce::Justification::centred, 1);
}

// ============================================================================
// SevenSegmentDisplay
// ============================================================================
void SevenSegmentDisplay::setText(const juce::String& twoChars)
{
    if (digits != twoChars)
    {
        digits = twoChars;
        repaint();
    }
}

void SevenSegmentDisplay::paint(juce::Graphics& g)
{
    const auto b = getLocalBounds().toFloat();
    // Recessed dark red-tinted acrylic window
    g.setColour(juce::Colour(0xff0b0505));
    g.fillRoundedRectangle(b, 3.0f);
    g.setColour(juce::Colour(0xff3e2321));
    g.drawRoundedRectangle(b.reduced(0.5f), 3.0f, 1.0f);

    const auto inner = b.reduced(5.0f, 4.0f);
    const float w = (inner.getWidth() - 5.0f) * 0.5f;
    const char c0 = digits.length() > 0 ? static_cast<char>(digits[0]) : ' ';
    const char c1 = digits.length() > 1 ? static_cast<char>(digits[1]) : ' ';

    drawDigit(g, { inner.getX(), inner.getY(), w, inner.getHeight() }, c0);
    drawDigit(g, { inner.getX() + w + 5.0f, inner.getY(), w, inner.getHeight() }, c1);
}

void SevenSegmentDisplay::drawDigit(juce::Graphics& g, juce::Rectangle<float> r, char c)
{
    // Bitmask order: a(top), b(tr), c(br), d(bot), e(bl), f(tl), g(mid)
    static const auto maskFor = [](char ch) -> uint8_t {
        switch (ch)
        {
            case '0': return 0b0111111;
            case '1': return 0b0000110;
            case '2': return 0b1011011;
            case '3': return 0b1001111;
            case '4': return 0b1100110;
            case '5': return 0b1101101;
            case '6': return 0b1111101;
            case '7': return 0b0000111;
            case '8': return 0b1111111;
            case '9': return 0b1101111;
            default:  return 0b0000000;
        }
    };

    const uint8_t mask = maskFor(c);
    const float t = std::max(2.0f, r.getWidth() * 0.16f);
    const float x0 = r.getX();
    const float x1 = r.getRight();
    const float y0 = r.getY();
    const float ym = r.getCentreY();
    const float y1 = r.getBottom();

    const std::array<juce::Rectangle<float>, 7> segs = {{
        { x0 + t,     y0,          r.getWidth() - 2 * t, t },                 // a
        { x1 - t,     y0 + t,      t,                    ym - y0 - 1.5f * t },// b
        { x1 - t,     ym + 0.5f*t, t,                    y1 - ym - 1.5f * t },// c
        { x0 + t,     y1 - t,      r.getWidth() - 2 * t, t },                 // d
        { x0,         ym + 0.5f*t, t,                    y1 - ym - 1.5f * t },// e
        { x0,         y0 + t,      t,                    ym - y0 - 1.5f * t },// f
        { x0 + t,     ym - 0.5f*t, r.getWidth() - 2 * t, t }                  // g
    }};

    for (size_t i = 0; i < 7; ++i)
    {
        const bool on = (mask & (1u << i)) != 0;
        if (on)
        {
            g.setColour(Colors::ledRedGlow.withAlpha(0.42f));
            g.fillRoundedRectangle(segs[i].expanded(1.5f, 1.5f), 1.5f);
            g.setColour(Colors::ledRedOn);
            g.fillRoundedRectangle(segs[i], 1.0f);
        }
        else
        {
            g.setColour(juce::Colour(0xff260c0b));
            g.fillRoundedRectangle(segs[i], 1.0f);
        }
    }
}

// ============================================================================
// ProphetScope
// ============================================================================
void ProphetScope::pushSamples(const std::array<float, ProphetXAudioProcessor::kScopeSize>& left,
                               const std::array<float, ProphetXAudioProcessor::kScopeSize>& right)
{
    const bool silent = nt::isAudioSilent(left.data(), static_cast<int>(left.size()))
        && nt::isAudioSilent(right.data(), static_cast<int>(right.size()));
    bufL = left;
    bufR = right;
    if (silent && wasSilent)
        return;
    wasSilent = silent;
    repaint();
}

void ProphetScope::paint(juce::Graphics& g)
{
    const auto b = getLocalBounds().toFloat();

    // Recessed vintage CRT oscilloscope bezel
    g.setColour(juce::Colour(0xff08090b));
    g.fillRoundedRectangle(b, 4.0f);

    const auto screen = b.reduced(2.0f);
    juce::ColourGradient crtBg(juce::Colour(0xff131010), screen.getCentreX(), screen.getCentreY(),
                               juce::Colour(0xff080708), screen.getX(), screen.getY(), true);
    g.setGradientFill(crtBg);
    g.fillRoundedRectangle(screen, 3.0f);

    // Graticule grid
    g.setColour(juce::Colour(0x22ff7844));
    g.drawHorizontalLine(static_cast<int>(screen.getCentreY()), screen.getX() + 2.0f, screen.getRight() - 2.0f);
    for (int i = 1; i < 4; ++i)
    {
        const float gx = screen.getX() + screen.getWidth() * (static_cast<float>(i) / 4.0f);
        g.drawVerticalLine(static_cast<int>(gx), screen.getY() + 2.0f, screen.getBottom() - 2.0f);
    }

    // Trigger on rising zero crossing in first half of buffer so waveform locks rock-solid
    constexpr int N = ProphetXAudioProcessor::kScopeSize;
    int trig = 0;
    for (int i = 1; i < N / 2; ++i)
    {
        if (bufL[static_cast<size_t>(i - 1)] <= 0.0f && bufL[static_cast<size_t>(i)] > 0.0f)
        {
            trig = i;
            break;
        }
    }

    const int drawSamples = N / 2;
    const float midY = screen.getCentreY();
    const float ampY = screen.getHeight() * 0.42f;

    juce::Path pathR, pathL;
    for (int i = 0; i < drawSamples; ++i)
    {
        const float x = screen.getX() + 2.0f
                      + (static_cast<float>(i) / static_cast<float>(drawSamples - 1)) * (screen.getWidth() - 4.0f);
        const float yR = midY - juce::jlimit(-1.0f, 1.0f, bufR[static_cast<size_t>(trig + i)] * 1.45f) * ampY;
        const float yL = midY - juce::jlimit(-1.0f, 1.0f, bufL[static_cast<size_t>(trig + i)] * 1.45f) * ampY;
        if (i == 0)
        {
            pathR.startNewSubPath(x, yR);
            pathL.startNewSubPath(x, yL);
        }
        else
        {
            pathR.lineTo(x, yR);
            pathL.lineTo(x, yL);
        }
    }

    g.saveState();
    g.reduceClipRegion(screen.toNearestInt());

    // Right channel soft warm amber trace
    g.setColour(Colors::ledAmber.withAlpha(0.45f));
    g.strokePath(pathR, juce::PathStrokeType(1.2f));

    // Left channel glowing Prophet phosphor trace
    g.setColour(Colors::ledRedOn.withAlpha(0.32f));
    g.strokePath(pathL, juce::PathStrokeType(3.6f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));
    g.setColour(juce::Colour(0xffff7a48));
    g.strokePath(pathL, juce::PathStrokeType(1.5f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

    g.restoreState();

    // Glass rim
    g.setColour(juce::Colour(0xff3d3f47));
    g.drawRoundedRectangle(b.reduced(0.5f), 4.0f, 1.0f);
}

// ============================================================================
// PerformanceWheel
// ============================================================================
PerformanceWheel::PerformanceWheel(const juce::String& titleText, bool springReturnToCenter)
    : title(titleText), springToCenter(springReturnToCenter)
{
}

void PerformanceWheel::setValue(float v)
{
    const float clamped = springToCenter ? juce::jlimit(-1.0f, 1.0f, v) : juce::jlimit(0.0f, 1.0f, v);
    if (std::abs(clamped - value) > 1.0e-4f)
    {
        value = clamped;
        repaint();
    }
}

void PerformanceWheel::paint(juce::Graphics& g)
{
    const auto b = getLocalBounds().toFloat();
    auto labelRect = b.withTop(b.getBottom() - 15.0f);
    auto slotRect = b.withTrimmedBottom(17.0f).reduced(6.0f, 2.0f);

    // Recessed black metal wheel well
    g.setColour(juce::Colour(0xff060709));
    g.fillRoundedRectangle(slotRect, 4.0f);
    g.setColour(juce::Colour(0xff383b44));
    g.drawRoundedRectangle(slotRect, 4.0f, 1.0f);

    // Inner ribbed wheel body
    const auto wheel = slotRect.reduced(4.0f, 4.0f);
    juce::ColourGradient wheelGrad(juce::Colour(0xff14161a), wheel.getTopLeft(),
                                   juce::Colour(0xff14161a), wheel.getBottomLeft(), false);
    wheelGrad.addColour(0.5, juce::Colour(0xff353942));
    g.setGradientFill(wheelGrad);
    g.fillRoundedRectangle(wheel, 3.0f);

    // Horizontal knurled grip ribs
    const float normPos = springToCenter ? (0.5f - value * 0.44f) : (0.92f - value * 0.84f);
    const float notchY = wheel.getY() + normPos * wheel.getHeight();

    g.setColour(juce::Colours::black.withAlpha(0.45f));
    for (float y = wheel.getY() + 4.0f; y < wheel.getBottom() - 3.0f; y += 5.0f)
        g.drawHorizontalLine(static_cast<int>(y), wheel.getX() + 2.0f, wheel.getRight() - 2.0f);

    // White thumb notch indicator
    const juce::Rectangle<float> notch(wheel.getX() + 3.0f, notchY - 2.5f, wheel.getWidth() - 6.0f, 5.0f);
    g.setColour(Colors::silkscreenWhite);
    g.fillRoundedRectangle(notch, 1.5f);

    // Label below wheel
    g.setColour(Colors::silkscreenWhite.withAlpha(0.92f));
    g.setFont(juce::FontOptions(9.8f, juce::Font::bold));
    g.drawFittedText(title, labelRect.toNearestInt(), juce::Justification::centred, 1);
}

void PerformanceWheel::updateFromMouseY(float y)
{
    const auto slotRect = getLocalBounds().toFloat().withTrimmedBottom(17.0f).reduced(10.0f, 6.0f);
    const float frac = juce::jlimit(0.0f, 1.0f, 1.0f - (y - slotRect.getY()) / std::max(1.0f, slotRect.getHeight()));
    value = springToCenter ? (frac * 2.0f - 1.0f) : frac;
    repaint();
    if (onValueChanged)
        onValueChanged(value);
}

void PerformanceWheel::mouseDown(const juce::MouseEvent& e)
{
    dragging = true;
    updateFromMouseY(e.position.y);
}

void PerformanceWheel::mouseDrag(const juce::MouseEvent& e)
{
    if (dragging)
        updateFromMouseY(e.position.y);
}

void PerformanceWheel::mouseUp(const juce::MouseEvent&)
{
    dragging = false;
    if (springToCenter)
    {
        value = 0.0f;
        repaint();
        if (onValueChanged)
            onValueChanged(0.0f);
    }
}

// ============================================================================
// VoiceLedStrip
// ============================================================================
void VoiceLedStrip::updateState(uint32_t mask, int maxVoices)
{
    if (voiceMask != mask || voiceCount != maxVoices)
    {
        voiceMask = mask;
        voiceCount = maxVoices;
        repaint();
    }
}

void VoiceLedStrip::paint(juce::Graphics& g)
{
    const auto b = getLocalBounds().toFloat();
    const int n = std::max(1, voiceCount);
    const float spacing = std::min(16.0f, b.getWidth() / static_cast<float>(n));
    const float totalW = spacing * static_cast<float>(n - 1);
    const float startX = b.getX() + (b.getWidth() - totalW) * 0.5f;
    const float cy = b.getCentreY();
    const float r = (n > 5) ? 3.0f : 3.6f;

    for (int i = 0; i < n; ++i)
    {
        const float cx = startX + static_cast<float>(i) * spacing;
        const bool lit = (voiceMask & (1u << static_cast<uint32_t>(i))) != 0u;

        // Bezel
        g.setColour(juce::Colour(0xff2c2f36));
        g.fillEllipse(cx - r - 1.2f, cy - r - 1.2f, (r + 1.2f) * 2.0f, (r + 1.2f) * 2.0f);

        if (lit)
        {
            g.setColour(Colors::ledRedGlow);
            g.fillEllipse(cx - r - 3.0f, cy - r - 3.0f, (r + 3.0f) * 2.0f, (r + 3.0f) * 2.0f);
            g.setColour(Colors::ledRedOn);
            g.fillEllipse(cx - r, cy - r, r * 2.0f, r * 2.0f);
            g.setColour(juce::Colour(0xffffc8bc));
            g.fillEllipse(cx - 1.1f, cy - 1.1f, 2.2f, 2.2f);
        }
        else
        {
            g.setColour(Colors::ledRedOff);
            g.fillEllipse(cx - r, cy - r, r * 2.0f, r * 2.0f);
        }
    }
}

// ============================================================================
// ThreeWayLedSwitch
// ============================================================================
ThreeWayLedSwitch::ThreeWayLedSwitch(const juce::String& opt0, const juce::String& opt1, const juce::String& opt2)
{
    const std::array<juce::String, 3> labels = { opt0, opt1, opt2 };
    for (int i = 0; i < 3; ++i)
    {
        buttons[static_cast<size_t>(i)].setButtonText(labels[static_cast<size_t>(i)]);
        buttons[static_cast<size_t>(i)].setClickingTogglesState(false);
        buttons[static_cast<size_t>(i)].onClick = [this, i] { setChoice(i); };
        addAndMakeVisible(buttons[static_cast<size_t>(i)]);
    }
}

void ThreeWayLedSwitch::attachTo(juce::AudioProcessorValueTreeState& apvts, const juce::String& paramId)
{
    state = &apvts;
    parameterId = paramId;
    syncFromParam();
}

void ThreeWayLedSwitch::syncFromParam()
{
    if (state == nullptr) return;
    if (auto* raw = state->getRawParameterValue(parameterId))
    {
        currentChoice = juce::jlimit(0, 2, static_cast<int>(std::round(raw->load())));
        for (int i = 0; i < 3; ++i)
            buttons[static_cast<size_t>(i)].setToggleState(i == currentChoice, juce::dontSendNotification);
    }
}

void ThreeWayLedSwitch::setChoice(int idx)
{
    currentChoice = juce::jlimit(0, 2, idx);
    for (int i = 0; i < 3; ++i)
        buttons[static_cast<size_t>(i)].setToggleState(i == currentChoice, juce::dontSendNotification);

    if (state != nullptr)
    {
        if (auto* p = state->getParameter(parameterId))
            p->setValueNotifyingHost(p->convertTo0to1(static_cast<float>(currentChoice)));
    }
}

void ThreeWayLedSwitch::resized()
{
    auto b = getLocalBounds();
    const int gap = 3;
    const int w = (b.getWidth() - gap * 2) / 3;
    for (int i = 0; i < 3; ++i)
        buttons[static_cast<size_t>(i)].setBounds(b.getX() + i * (w + gap), b.getY(), w, b.getHeight());
}

// ============================================================================
// TwoWayLedRocker
// ============================================================================
TwoWayLedRocker::TwoWayLedRocker(const juce::String& opt0, const juce::String& opt1)
{
    buttons[0].setButtonText(opt0);
    buttons[1].setButtonText(opt1);
    for (int i = 0; i < 2; ++i)
    {
        buttons[static_cast<size_t>(i)].setClickingTogglesState(false);
        buttons[static_cast<size_t>(i)].onClick = [this, i] { setChoice(i); };
        addAndMakeVisible(buttons[static_cast<size_t>(i)]);
    }
}

void TwoWayLedRocker::attachTo(juce::AudioProcessorValueTreeState& apvts, const juce::String& paramId)
{
    state = &apvts;
    parameterId = paramId;
    syncFromParam();
}

void TwoWayLedRocker::syncFromParam()
{
    if (state == nullptr) return;
    if (auto* raw = state->getRawParameterValue(parameterId))
    {
        currentChoice = juce::jlimit(0, 1, static_cast<int>(std::round(raw->load())));
        buttons[0].setToggleState(currentChoice == 0, juce::dontSendNotification);
        buttons[1].setToggleState(currentChoice == 1, juce::dontSendNotification);
    }
}

void TwoWayLedRocker::setChoice(int idx)
{
    currentChoice = juce::jlimit(0, 1, idx);
    buttons[0].setToggleState(currentChoice == 0, juce::dontSendNotification);
    buttons[1].setToggleState(currentChoice == 1, juce::dontSendNotification);

    if (state != nullptr)
    {
        if (auto* p = state->getParameter(parameterId))
            p->setValueNotifyingHost(p->convertTo0to1(static_cast<float>(currentChoice)));
    }
}

void TwoWayLedRocker::resized()
{
    auto b = getLocalBounds();
    const int gap = 3;
    const int w = (b.getWidth() - gap) / 2;
    buttons[0].setBounds(b.getX(), b.getY(), w, b.getHeight());
    buttons[1].setBounds(b.getX() + w + gap, b.getY(), b.getWidth() - w - gap, b.getHeight());
}

} // namespace prophetx::ui
